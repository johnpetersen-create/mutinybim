// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment jsdom
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EnergyReportButton } from '../src/editor/ventilation/EnergyReportButton'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import {
  DEFAULT_SETTINGS,
  SITE_ID,
  SPACE_EDGE_BOUNDARIES_KEY,
  SPACE_ROLE_KEY,
  asElementId,
  asRevision,
  commandSchema,
  executeCommand,
  organizationOf,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type Level,
  type ModelState,
  type Opening,
  type SiteElement,
  type Space,
  type ViewElement,
  type Wall,
} from '@permitzip/bim-kernel'
import {
  SpaceBoundaryProperties,
  buildEdgeBoundaryOverrideCommand,
  buildSpaceRoleCommand,
} from '../src/editor/spaces/SpaceBoundaryProperties'
import {
  SiteOrientationControl,
  buildSiteOrientationCommand,
} from '../src/editor/site/SiteOrientationControl'
import {
  PerformanceLibraryPanel,
  buildDeleteCurveCommand,
  buildDeleteScheduleCommand,
  buildUpsertCurveCommand,
  buildUpsertScheduleCommand,
  createDefaultCurveGrid,
  createDefaultScheduleGrid,
  sampleCurvePreviewSeries,
} from '../src/editor/ventilation/PerformanceLibraryPanel'
import {
  SCENARIO_PRESETS,
  ScenarioComparePanel,
  buildPresetScenarioOverlay,
} from '../src/editor/ventilation/ScenarioComparePanel'
import {
  availableDiagramKinds,
  createDiagramCommand,
  hintsCommand,
  isComposableSchematicDiagram,
  scopePresetsForDiagramKind,
  siblingsOf,
} from '../src/editor/diagrams/diagram-commands'
import { DiagramProperties } from '../src/editor/diagrams/DiagramProperties'

installFirstPartyAddOns()

beforeAll(() => {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false
  }
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = () => {}
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => {}
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {}
  }
})

const rec = (id: string) => ({ id: asElementId(id), version: 1, authoredRev: {} })

const LEVEL_1: Level = {
  ...rec('lvl-1'),
  kind: 'level',
  name: 'Level 1',
  elevationMm: 0,
  partition: { level: '*', zone: '*', discipline: 'architecture' },
}

const SITE_EL: SiteElement = {
  ...rec(SITE_ID),
  kind: 'site',
  basePoint: { x: 0, y: 0, z: 0 },
  basePointShared: { eastWest: 0, northSouth: 0, elevation: 0 },
  trueNorthDeg: 15,
  planNorthLabel: 'Street North',
  surveyPoint: { x: 0, y: 0, z: 0 },
  location: {
    latitudeDeg: 37.5407,
    longitudeDeg: -77.436,
    elevationMm: 50_292,
    timeZoneOffsetHours: -5,
    label: 'Richmond, VA',
  },
  climate: {
    climateZone: '4A',
    stationId: 'KRIC',
    stationName: 'Richmond Intl AP',
  },
  partition: { level: '*', zone: '*', discipline: 'architecture' },
}

function makeRoomModel(units: 'imperial' | 'metric' = 'imperial'): ModelState {
  const part = { level: LEVEL_1.name, zone: 'Z1', discipline: 'architecture' as const }
  const w = 6096
  const d = 4572
  const walls: Wall[] = [
    { ...rec('wall-s'), kind: 'wall', start: { x: 0, y: 0 }, end: { x: w, y: 0 }, height: 3048, thickness: 200, wallType: 'Exterior', partition: part },
    { ...rec('wall-e'), kind: 'wall', start: { x: w, y: 0 }, end: { x: w, y: d }, height: 3048, thickness: 200, wallType: 'Exterior', partition: part },
    { ...rec('wall-n'), kind: 'wall', start: { x: w, y: d }, end: { x: 0, y: d }, height: 3048, thickness: 200, wallType: 'Exterior', partition: part },
    { ...rec('wall-w'), kind: 'wall', start: { x: 0, y: d }, end: { x: 0, y: 0 }, height: 3048, thickness: 200, wallType: 'Exterior', partition: part },
  ]
  const win: Opening = {
    ...rec('win-1'),
    kind: 'opening',
    openingType: 'window',
    mark: 'W-1',
    hostId: asElementId('wall-s'),
    offset: 1200,
    width: 2400,
    height: 1500,
    position: { x: 2400, y: 0 },
    values: {
      'architecture.thermal_transmittance': 2.8,
      'architecture.shgc': 0.55,
    },
    partition: part,
  }
  const space: Space = {
    ...rec('sp-101'),
    kind: 'space',
    number: '101',
    name: 'Open Office',
    levelId: LEVEL_1.id,
    ceilingHeightMm: 3048,
    bounds: {
      kind: 'bounded',
      levelId: LEVEL_1.id,
      seed: { x: w / 2, y: d / 2 },
      boundary: [
        { elementId: asElementId('wall-s'), start: { x: 0, y: 0 }, end: { x: w, y: 0 } },
        { elementId: asElementId('wall-e'), start: { x: w, y: 0 }, end: { x: w, y: d } },
        { elementId: asElementId('wall-n'), start: { x: w, y: d }, end: { x: 0, y: d } },
        { elementId: asElementId('wall-w'), start: { x: 0, y: d }, end: { x: 0, y: 0 } },
      ],
      outline: [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: d },
        { x: 0, y: d },
      ],
    },
    origin: { kind: 'drawn' },
    values: {
      'mechanical.lighting_w_per_m2': 10.5,
    },
  }
  const elements: BimElement[] = [LEVEL_1, SITE_EL, ...walls, win, space]
  return {
    modelId: 'wave3-ui-test',
    elements: Object.fromEntries(elements.map((el) => [el.id, el])),
    connections: [],
    revision: asRevision(1),
    settings: { ...DEFAULT_SETTINGS, unitSystem: units },
  }
}

function applyCmd(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, command))
  if (!res.ok) throw new Error(`Command ${command.type} failed: ${res.error.message}`)
  return res.model
}

describe('SpaceBoundaryProperties — space role & edge boundary overrides', () => {
  it('renders cleanly read-only when onDispatch is omitted and formats edge lengths in model units', () => {
    const usModel = makeRoomModel('imperial')
    const { rerender } = render(<SpaceBoundaryProperties model={usModel} spaceId={asElementId('sp-101')} />)

    expect(screen.getByTestId('space-role-readout')).toHaveTextContent('Occupied room')
    expect(screen.getByTestId('space-bounded-by')).toBeInTheDocument()
    expect(screen.queryByTestId('space-role-select')).not.toBeInTheDocument()
    expect(screen.queryByTestId('space-edge-override-0')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('space-bounded-by-row')[0]?.textContent).toContain("20'-0\"")

    const metricModel = makeRoomModel('metric')
    rerender(<SpaceBoundaryProperties model={metricModel} spaceId={asElementId('sp-101')} />)
    expect(screen.getAllByTestId('space-bounded-by-row')[0]?.textContent).toMatch(/6[\s,]096\s*mm/)
  })

  it('builds and dispatches valid set_element_values commands for space.role and per-edge overrides', () => {
    const model = makeRoomModel('imperial')
    const space = model.elements['sp-101'] as Space

    const roleCmd = buildSpaceRoleCommand(space.id, 'void_open_to_below')
    expect(() => commandSchema.parse(roleCmd)).not.toThrow()
    expect(roleCmd).toEqual({
      type: 'set_element_values',
      elementIds: ['sp-101'],
      values: { [SPACE_ROLE_KEY]: 'void_open_to_below' },
    })

    const ovCmd = buildEdgeBoundaryOverrideCommand(space, 'wall-e', 'adiabatic', ['1'])
    expect(() => commandSchema.parse(ovCmd)).not.toThrow()
    expect(ovCmd).toEqual({
      type: 'set_element_values',
      elementIds: ['sp-101'],
      values: { [SPACE_EDGE_BOUNDARIES_KEY]: '{"wall-e":"adiabatic"}' },
    })

    const afterOv = applyCmd(model, ovCmd)
    const clearCmd = buildEdgeBoundaryOverrideCommand(afterOv.elements['sp-101'] as Space, 'wall-e', 'auto', ['1'])
    expect(clearCmd).toEqual({
      type: 'set_element_values',
      elementIds: ['sp-101'],
      values: { [SPACE_EDGE_BOUNDARIES_KEY]: '{}' },
    })

    const onDispatch = jest.fn<string | null, [Command, string?]>(() => null)
    render(
      <SpaceBoundaryProperties
        model={afterOv}
        spaceId={asElementId('sp-101')}
        canEdit={true}
        onDispatch={onDispatch}
      />,
    )
    expect(screen.getByTestId('space-role-select')).toBeInTheDocument()
    expect(screen.getByTestId('space-edge-override-badge-1')).toHaveTextContent('Adiabatic')
  })
})

describe('SiteOrientationControl — Plan North / True North + compass', () => {
  it('builds valid set_true_north commands with angleDeg and planNorthLabel and renders live SVG compass', async () => {
    const model = makeRoomModel()
    expect(buildSiteOrientationCommand(SITE_EL, 15, 'Street North')).toBeNull()

    const cmd = buildSiteOrientationCommand(SITE_EL, 32.5, 'Campus North')
    expect(cmd).toEqual({ type: 'set_true_north', angleDeg: 32.5, planNorthLabel: 'Campus North' })
    expect(() => commandSchema.parse(cmd)).not.toThrow()

    const clearLabelCmd = buildSiteOrientationCommand(SITE_EL, 15, '')
    expect(clearLabelCmd).toEqual({ type: 'set_true_north', planNorthLabel: null })
    expect(() => commandSchema.parse(clearLabelCmd)).not.toThrow()

    const onDispatch = jest.fn<string | null, [Command, string]>(() => null)
    render(<SiteOrientationControl model={model} canEdit={true} onDispatch={onDispatch} />)

    expect(screen.getByTestId('site-orientation-compass')).toBeInTheDocument()
    expect(screen.getByTestId('site-orientation-needle')).toHaveAttribute('transform', 'rotate(15 56 56)')

    fireEvent.change(screen.getByTestId('site-true-north-input'), { target: { value: '45' } })
    fireEvent.change(screen.getByTestId('site-plan-north-label-input'), { target: { value: 'Campus North' } })
    expect(screen.getByTestId('site-orientation-needle')).toHaveAttribute('transform', 'rotate(45 56 56)')

    fireEvent.click(screen.getByTestId('site-orientation-save'))
    await waitFor(() => {
      expect(onDispatch).toHaveBeenCalledTimes(1)
    })
    const [dispatched] = onDispatch.mock.calls[0]!
    expect(dispatched).toEqual({ type: 'set_true_north', angleDeg: 45, planNorthLabel: 'Campus North' })
    expect(() => commandSchema.parse(dispatched)).not.toThrow()
  })
})

describe('PerformanceLibraryPanel — Curves & Operating Schedules editor', () => {
  it('validates & builds upsert/delete commands and samples 1D/2D curves for SVG sparkline', () => {
    const schedGrid = createDefaultScheduleGrid('occ-1', 'Office Occ')
    const builtSched = buildUpsertScheduleCommand(schedGrid)
    expect(builtSched.ok).toBe(true)
    if (builtSched.ok) {
      expect(builtSched.command.type).toBe('upsert_operating_schedule')
      expect(() => commandSchema.parse(builtSched.command)).not.toThrow()
    }

    const badSched = buildUpsertScheduleCommand({
      ...schedGrid,
      rows: [{ ...schedGrid.rows[0]!, hourly: new Array<number>(24).fill(2.5) }],
    })
    expect(badSched.ok).toBe(false)

    for (const kind of ['table_lookup', 'quadratic', 'cubic', 'biquadratic', 'table_lookup_nd'] as const) {
      const grid = createDefaultCurveGrid(kind)
      const built = buildUpsertCurveCommand(`curve-${kind}`, `Test ${kind}`, grid)
      expect(built.ok).toBe(true)
      if (built.ok) {
        expect(() => commandSchema.parse(built.command)).not.toThrow()
        if (built.command.type === 'upsert_performance_curve') {
          const preview = sampleCurvePreviewSeries(built.command.curve)
          expect(preview.series.length).toBeGreaterThan(0)
          expect(preview.series[0]!.points.length).toBeGreaterThan(0)
        }
      }
    }

    expect(() => commandSchema.parse(buildDeleteScheduleCommand('occ-1'))).not.toThrow()
    expect(() => commandSchema.parse(buildDeleteCurveCommand('curve-quadratic'))).not.toThrow()
  })

  it('renders embedded schedules/curves from organizationOf(model) and dispatches save edits', async () => {
    let model = makeRoomModel()
    const schedBuilt = buildUpsertScheduleCommand(createDefaultScheduleGrid('office-occ', 'Office Occ'))
    const curveBuilt = buildUpsertCurveCommand('dx-eir', 'DX EIR vs PLR', createDefaultCurveGrid('table_lookup'))
    expect(schedBuilt.ok && curveBuilt.ok).toBe(true)
    if (schedBuilt.ok) model = applyCmd(model, schedBuilt.command)
    if (curveBuilt.ok) model = applyCmd(model, curveBuilt.command)

    expect(organizationOf(model).operatingSchedules).toHaveLength(1)
    expect(organizationOf(model).performanceCurves).toHaveLength(1)

    const onDispatch = jest.fn<string | null, [Command, string]>(() => null)
    render(<PerformanceLibraryPanel model={model} canEdit={true} onDispatch={onDispatch} />)

    expect(screen.getByTestId('schedule-sparkline')).toBeInTheDocument()
    expect(screen.getByTestId('perf-schedule-item-office-occ')).toBeInTheDocument()

    fireEvent.change(screen.getByTestId('schedule-hour-10'), { target: { value: '0.85' } })
    fireEvent.click(screen.getByTestId('perf-save-schedule-btn'))
    await waitFor(() => {
      expect(onDispatch).toHaveBeenCalledTimes(1)
    })
    expect(onDispatch.mock.calls[0]![0].type).toBe('upsert_operating_schedule')
  })
})

describe('ScenarioComparePanel — Pure-model live comparison & Apply to Model', () => {
  it('opens the title bar energy report, inspects a month and switches designs without edits', async () => {
    const model = makeRoomModel('metric')
    const before = JSON.stringify(model)
    render(<EnergyReportButton model={model} projectName="Sample office" />)
    fireEvent.click(screen.getByRole('button', { name: 'Energy report' }))
    const dialog = await screen.findByRole('dialog', { name: 'Energy performance' })
    expect(dialog).toHaveTextContent('Sample office')
    expect(dialog).toHaveTextContent('kWh/m²·yr')
    fireEvent.focus(screen.getByRole('button', { name: /^January ·/ }))
    expect(dialog).toHaveTextContent('kWh electricity')
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'reduced_lpd' } })
    expect(dialog).toHaveTextContent('Compared with baseline')
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(JSON.stringify(model)).toBe(before)
  })

  it('keeps a meter import local to the open report and model revision', async () => {
    const model = makeRoomModel('metric')
    const { rerender } = render(<EnergyReportButton model={model} projectName="Sample office" />)
    fireEvent.click(screen.getByRole('button', { name: 'Energy report' }))
    await screen.findByRole('dialog', { name: 'Energy performance' })
    const months = 'January February March April May June July August September October November December'.split(' ')
    const csv = ['Date/Time,Electricity:Facility [kWh](Monthly),NaturalGas:Facility [kWh](Monthly)',
      ...months.map(m => m + ',10,5')].join('\n')
    const file = { name: 'office.csv', size: csv.length, text: async () => csv }
    fireEvent.change(screen.getByLabelText('EnergyPlus meter CSV'), { target: { files: [file] } })
    await screen.findByText(/EnergyPlus meter results/)
    expect(screen.getByRole('button', { name: /^January ·/ })).toHaveAccessibleName(/15 kWh total · 10 kWh electricity · 5 kWh natural gas/)
    rerender(<EnergyReportButton model={{ ...model, revision: asRevision(model.revision + 1) }} projectName="Sample office" />)
    await screen.findByText(/Annual model estimate/)
    expect(screen.queryByText(/office\.csv/)).toBeNull()
    expect(screen.getByRole('combobox')).toHaveValue('baseline')
  })

  it('evaluates all 3 built-in presets without mutating the model and dispatches undoable batch_edits on Apply', async () => {
    const model = makeRoomModel()
    const beforeSnapshot = JSON.stringify(model.elements)
    const onDispatch = jest.fn<string | null, [Command, string]>(() => null)

    expect(SCENARIO_PRESETS).toHaveLength(3)
    for (const p of SCENARIO_PRESETS) {
      const ov = buildPresetScenarioOverlay(p.id, model)
      expect(ov.scenario.id).toBe(p.id)
    }

    render(<ScenarioComparePanel model={model} canEdit={true} onDispatch={onDispatch} />)

    expect(screen.getByTestId('scenario-compare-table')).toBeInTheDocument()
    expect(screen.getByTestId('scenario-eui-chart')).toBeInTheDocument()
    expect(screen.getByTestId('scenario-row-baseline')).toBeInTheDocument()
    expect(screen.getByTestId('scenario-row-high_perf_glazing')).toBeInTheDocument()
    expect(screen.getByTestId('scenario-row-high_r_wall')).toBeInTheDocument()
    expect(screen.getByTestId('scenario-row-reduced_lpd')).toBeInTheDocument()

    // Pure comparison never mutates the live model
    expect(JSON.stringify(model.elements)).toBe(beforeSnapshot)

    // Add a custom scenario via the builder
    fireEvent.click(screen.getByTestId('scenario-toggle-custom-builder'))
    fireEvent.change(screen.getByTestId('scenario-custom-name'), { target: { value: 'Ultra-Low LPD' } })
    fireEvent.change(screen.getByTestId('scenario-custom-value'), { target: { value: '3.2' } })
    fireEvent.click(screen.getByTestId('scenario-custom-add'))
    expect(screen.getAllByText('Ultra-Low LPD').length).toBeGreaterThanOrEqual(1)

    // Click Apply to Model on Reduced LPD preset
    fireEvent.click(screen.getByTestId('scenario-apply-reduced_lpd'))
    await waitFor(() => {
      expect(onDispatch).toHaveBeenCalledTimes(1)
    })
    const [appliedCmd] = onDispatch.mock.calls[0]!
    expect(appliedCmd.type).toBe('batch_edits')
    expect(() => commandSchema.parse(appliedCmd)).not.toThrow()
  })
})

describe('Generalized Diagrams — hydronic_schematic & hvac_system_schematic', () => {
  it('enumerates pack-contributed diagram kinds and exposes composable schematic hint controls', () => {
    const model = makeRoomModel()
    const kinds = availableDiagramKinds().map((k) => k.kind)
    expect(kinds).toContain('hydronic_schematic')
    expect(kinds).toContain('hvac_system_schematic')

    const hydronicCmd = createDiagramCommand(model, 'hydronic_schematic', 'view-hyd-1')
    const hvacCmd = createDiagramCommand(model, 'hvac_system_schematic', 'view-hvac-1')
    expect(() => commandSchema.parse(hydronicCmd)).not.toThrow()
    expect(() => commandSchema.parse(hvacCmd)).not.toThrow()

    const hvacView: ViewElement = {
      ...rec('view-hvac-1'),
      kind: 'view',
      name: 'HVAC system schematic',
      viewType: 'detail',
      cropMin: { x: 0, y: 0 },
      cropMax: { x: 1000, y: 1000 },
      props: { diagram: { kind: 'hvac_system_schematic' } },
      partition: { level: '*', zone: '*', discipline: 'mechanical' },
    }
    expect(isComposableSchematicDiagram(hvacView)).toBe(true)
    expect(siblingsOf(model, hvacView, 'any-el')).toBeNull()
    expect(scopePresetsForDiagramKind('hydronic_schematic').length).toBeGreaterThan(2)
    expect(scopePresetsForDiagramKind('hvac_system_schematic').length).toBeGreaterThan(2)

    const hintCmd = hintsCommand(hvacView, {
      showInternalSections: false,
      showControls: false,
      systemScope: 'air',
    })
    expect(hintCmd).not.toBeNull()
    if (hintCmd) expect(() => commandSchema.parse(hintCmd)).not.toThrow()

    const submit = jest.fn<string | null, [Command, string?]>(() => null)
    render(
      <DiagramProperties
        model={model}
        view={hvacView}
        selectedIds={[]}
        canEdit={true}
        blockedReason=""
        submit={submit}
        onSelect={jest.fn()}
      />,
    )

    expect(screen.getByTestId('diagram-properties')).toHaveTextContent('HVAC system schematic')
    expect(screen.getByTestId('diagram-show-internal-sections')).toBeInTheDocument()
    expect(screen.getByTestId('diagram-show-controls')).toBeInTheDocument()
    expect(screen.getByTestId('diagram-system-scope')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('diagram-show-controls'))
    expect(submit).toHaveBeenCalledTimes(1)
    const [ctrlCmd] = submit.mock.calls[0]!
    expect(ctrlCmd.type).toBe('set_view_properties')
    expect(() => commandSchema.parse(ctrlCmd)).not.toThrow()
  })
})
