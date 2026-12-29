/**
 * Metric leak scoreboard (#659): a model saved with `settings.unitSystem: 'metric'`
 * should read in millimetres and metres on every surface, never feet and inches.
 *
 * Each case calls the pure function a surface uses to turn a length, height or
 * area into text, or renders the surface. Cases that leak today are
 * `it.failing`; a fix that makes a surface follow the model flips its case to
 * `it`. Where a formatter takes no units yet, the case passes the model's unit
 * system as a last argument (the convention of the kernel's `lengthText` and
 * `describeModelDelta`), so adding that parameter is the fix. Every converted
 * surface also has an imperial case: its text there is what it printed before.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import {
  areaText,
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  describeModelDelta,
  displayProfileOf,
  evaluateSchedule,
  formatLength,
  lengthText,
  levelHeightLabel,
  paperSizeText,
  parseLengthText,
  styleOf,
  tagAreaText,
  tagFieldValue,
  quantityText,
  unitSystemOf,
  type BimElement,
  type Level,
  type ModelState,
  type Opening,
  type RunSegment,
  type UnitSystem,
  type ViewMapping,
  type Wall,
} from '@permitzip/bim-kernel'
import { PROFILE_METRIC_MM, PROFILE_US_FEET_INCHES } from '@permitzip/bim-units'
import { feetInches, feetText } from '../src/editor/placement'
import { parseFeet, parseLengthMm } from '../src/editor/parse-feet'
import { wallTopWords } from '../src/editor/architecture/workflow-host'
import { endDragHint } from '../src/editor/architecture/WallEndGrips'
import { parseWallHeight, WallTopField } from '../src/editor/architecture/WallTopField'
import { WallHeightEntry } from '../src/editor/architecture/WallHeightEntry'
import { OpeningSillField } from '../src/editor/architecture/OpeningSillField'
import { formatFt2 } from '../src/editor/spaces/space-rows'
import { boundaryAreaText, boundaryLengthText } from '../src/editor/spaces/SpaceBoundaryProperties'
import { profileSizeText, selectionRows } from '../src/editor/selection-rows'
import { GroupProperties } from '../src/editor/GroupProperties'
import { MountingPlaneDialog, MountingPlaneProperties } from '../src/editor/MountingPlaneDialog'
import { PartInspector } from '../src/editor/inspector/PartInspector'
import { TooltipProvider } from '../src/ui/tooltip'

const id = asElementId
const meta = { version: 0, authoredRev: {} }
const level: Level = { ...meta, id: id('l1'), kind: 'level', elevationMm: 3200, name: 'Level 1' }
const duct: RunSegment = {
  ...meta, id: id('d1'), kind: 'run_segment', domain: 'duct', levelId: level.id, systemId: id('sys'),
  start: { x: 0, y: 0, z: 2700 }, end: { x: 1829, y: 0, z: 2700 }, size: { shape: 'round', diameter: 200 }, links: {}, branches: [], flow: 0,
}
const model: ModelState = {
  modelId: 'metric-leaks', revision: asRevision(1), settings: { ...DEFAULT_SETTINGS, unitSystem: 'metric' }, connections: [],
  elements: { [level.id]: level, [duct.id]: duct },
}
const units: UnitSystem = unitSystemOf(model)

/** Text a metric reader expects: no foot or inch marks, no ft/in/SF words. */
function expectMetric(text: string): void {
  expect(text).not.toMatch(/['"′″]|\bft\b|\bin\b|sq ft|\bSF\b|ft²/)
  expect(text).toMatch(/\d/)
}

/** A formatter called with the model's units appended (the fix adds that parameter). */
function withUnits<A extends unknown[], R>(f: (...args: A) => R): (...args: [...A, UnitSystem]) => R {
  return f as unknown as (...args: [...A, UnitSystem]) => R
}

it('the model under test is metric', () => {
  expect(units).toBe('metric')
})

describe('surfaces that already follow settings.unitSystem', () => {
  // Run end measurement, wall revision playback, part update review, walls-to-room gap.
  it('kernel lengthText', () => {
    expectMetric(lengthText(1829, units))
    expect(lengthText(1829, units)).toMatch(/mm$/)
  })
  // Level tools, architect levels dialog, level lines layer.
  it('levelHeightLabel', () => expectMetric(levelHeightLabel(3200, units)))
  // Drag label in the drawing layer (ModelDrawingLayer).
  it('describeModelDelta', () => expectMetric(describeModelDelta({ kind: 'plan' } as unknown as ViewMapping, { x: 1829, y: 610, z: 0 }, units)))
  // Sheet markup refusals and frame sizes.
  it('paperSizeText', () => expectMetric(paperSizeText(914, 610, units)))
})

const imperial: UnitSystem = 'imperial'
const ductSeg = { ...meta, id: id('ds1'), kind: 'duct_segment', start: { x: 0, y: 0 }, end: { x: 1829, y: 0 }, profile: { shape: 'rect', width: 356, height: 254 } } as unknown as BimElement
const tap = { ...meta, id: id('t1'), kind: 'tap', s: 1829 } as unknown as BimElement
const wall: Wall = { ...meta, id: id('w1'), kind: 'wall', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, height: 2743, thickness: 150, wallType: 'Wall',
  partition: { level: level.name, zone: 'Z1', discipline: 'architecture' } }
const window: Opening = { ...meta, id: id('o1'), kind: 'opening', openingType: 'window', mark: 'W1', hostId: wall.id, offset: 3000, width: 1200, height: 1200, position: { x: 3000, y: 0 } }
const withWall = (unitSystem: UnitSystem): ModelState => ({ ...model, settings: { ...DEFAULT_SETTINGS, unitSystem }, elements: { ...model.elements, [wall.id]: wall, [window.id]: window } })
const noop = () => null

describe('shared helpers (kernel display-units, editor placement and parse-feet)', () => {
  it('displayProfileOf maps a unit system, a model or its settings to a profile', () => {
    expect(displayProfileOf('metric')).toBe(PROFILE_METRIC_MM)
    expect(displayProfileOf(model)).toBe(PROFILE_METRIC_MM)
    expect(displayProfileOf(DEFAULT_SETTINGS)).toBe(PROFILE_US_FEET_INCHES)
    expect(displayProfileOf(null)).toBe(PROFILE_US_FEET_INCHES)
  })
  it('areaText prints m² to 0.01 or whole sq ft', () => {
    expectMetric(areaText(9.29e6, units))
    expect(areaText(9.29e6, units)).toMatch(/^9\.29 m²$/)
    expect(areaText(92.903e6, imperial)).toBe('1,000 sq ft')
  })
  it('parseLengthText reads metric on a metric model and feet on an imperial one', () => {
    expect(parseLengthText('600', units)).toBeCloseTo(600, 6)
    expect(parseLengthText('2.4 m', units)).toBeCloseTo(2400, 6)
    expect(parseLengthText('60 cm', units)).toBeCloseTo(600, 6)
    expect(parseLengthText(lengthText(2743, units), units)).toBeCloseTo(2743, 6)
    expect(parseLengthText(`2'6"`, units)).toBeCloseTo(762, 6)
    expect(parseLengthText('2', imperial)).toBeCloseTo(609.6, 6)
    expect(parseLengthText(`2'6"`, imperial)).toBeCloseTo(762, 6)
    expect(parseLengthText('600 mm', imperial)).toBeCloseTo(600, 6)
    expect(parseLengthText('tall', units)).toBeNull()
  })
  // Shared editor formatter (placement.ts): run properties length (#666 passes `unitSystemOf(model)`), sill/top fields.
  it('editor feetInches', () => {
    expectMetric(feetInches(1829, units))
    expect(feetInches(1829, imperial)).toBe(`6'-0"`)
    expect(feetInches(1829)).toBe(`6'-0"`)
  })
  it('editor feetText (summary rows)', () => {
    expectMetric(feetText(1829, units))
    expect(feetText(1829)).toBe('6.0 ft')
  })
  // Typed lengths in wall top, sill and group move fields.
  it('length input accepts millimetres', () => {
    expect(parseFeet('600 mm')).toBeCloseTo(600 / 304.8, 6)
    expect(parseFeet(`2'6"`)).toBeCloseTo(2.5, 6)
    expect(parseLengthMm('600', units)).toBeCloseTo(600, 6)
    expect(parseLengthMm('2', imperial)).toBeCloseTo(609.6, 6)
    expect(parseWallHeight('2.4 m', units)).toEqual({ mm: 2400 })
    expect(parseWallHeight(`10'-0"`)).toEqual({ mm: 3048 })
  })
})

describe('property surfaces that follow the model (#659)', () => {
  // Wall tool hint bar (workflow-host wallTopWords).
  it('wall tool height hint', () => {
    expectMetric(wallTopWords({ wallHeightMm: 3000, upTo: null }, false, null, units))
    expect(wallTopWords({ wallHeightMm: 3048, upTo: null }, false)).toBe(`walls 10'-0" tall (no level above to run up to) · H: type a height`)
  })
  // Spaces list and zone areas (space-rows formatFt2 takes ft²).
  it('spaces area column', () => {
    expectMetric(formatFt2(10, units))
    expect(formatFt2(1250)).toBe('1,250 sq ft')
    expect(formatFt2(null, units)).toBe('—')
  })
  // Space boundary properties: edge lengths and wall areas.
  it('space boundary lengths and areas', () => {
    expectMetric(boundaryLengthText(6, units))
    expectMetric(boundaryAreaText(12.5, units))
    expect(boundaryLengthText(6.096)).toBe(`20'-0"`)
    expect(boundaryAreaText(12.5)).toBe('135 sq ft')
  })
  // Selection panel rows, duct size and computed fields.
  it('selection panel rows', () => {
    for (const el of [ductSeg, tap]) for (const [, v] of selectionRows(el, units).rows.slice(0, 2)) if (/\d/.test(v) && !v.startsWith('ds1') && !v.startsWith('t1')) expectMetric(v)
    expect(selectionRows(ductSeg).rows.slice(0, 2)).toEqual([['Size', '14" × 10"'], ['Length', '6.0 ft']])
    expect(selectionRows(tap).rows[0]).toEqual(['Position on trunk', '6.0 ft from start'])
    expect(profileSizeText({ shape: 'round', diameter: 305 }, units)).toMatch(/^305 mm round$/)
    expect(profileSizeText({ shape: 'round', diameter: 305 })).toBe('12" round')
    expectMetric(quantityText(model, 'length', 14, 'in'))
    expect(quantityText({ settings: { ...model.settings, unitSystem: 'imperial' as const } }, 'length', 14, 'in')).toBe('14.00 in')
  })
  it('part inspector height and lengths', () => {
    const part = { ...meta, id: id('p1'), kind: 'part', typeId: id('pt'), levelId: level.id, mark: 'P-1', offsetMm: 1200, values: {}, position: { x: 0, y: 0 } } as never
    const props = { part, type: null, typeId: 'pt', levelName: 'Level 1', canEdit: true, saving: 'saved' as const, saveMessage: null, formatValue: () => '', partsOfType: () => 1, onInstance: noop, onType: noop, onRotate: noop, onDelete: () => {} }
    const metric = render(<TooltipProvider><PartInspector {...props} profile={displayProfileOf(units)} /></TooltipProvider>)
    expect(screen.getByLabelText('Height above level (mm)')).toHaveValue('1200')
    metric.unmount()
    render(<TooltipProvider><PartInspector {...props} /></TooltipProvider>)
    expect(screen.getByLabelText('Height above level (ft)')).toHaveValue('3.937')
  })
  it.each([
    { system: 'imperial', label: 'Height above level (ft)', refusal: 'Height above the level must be a number of feet.' },
    { system: 'metric', label: 'Height above level (mm)', refusal: 'Height above the level must be a length in millimetres.' },
  ] as const)('refuses a blank part height and takes 0 ($system)', ({ system, label, refusal }) => {
    const part = { ...meta, id: id('p1'), kind: 'part', typeId: id('pt'), levelId: level.id, mark: 'P-1', offsetMm: 3048, values: {}, position: { x: 0, y: 0 } } as never
    const type = { familyName: 'Box', typeName: 'Box', category: 'generic', geometry: [], connectors: [], instanceParams: [], typeParams: [], typeValues: {} } as never
    const onInstance = jest.fn(() => null)
    render(<TooltipProvider><PartInspector part={part} type={type} typeId="pt" levelName="Level 1" canEdit saving="saved" saveMessage={null} formatValue={() => ''} partsOfType={() => 1} onInstance={onInstance} onType={noop} onRotate={noop} onDelete={() => {}} {...(system === 'metric' ? { profile: displayProfileOf(units) } : {})} /></TooltipProvider>)
    for (const blank of ['', '  ']) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: blank } })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      expect(screen.getByRole('alert')).toHaveTextContent(refusal)
    }
    expect(onInstance).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(label), { target: { value: '0' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(onInstance).toHaveBeenCalledWith({}, undefined, -3048)
  })
  it('refuses a blank mounting plane height and takes 0', () => {
    const onSave = jest.fn(() => null)
    const plane = { ...meta, id: id('mp'), kind: 'mounting_plane', levelId: level.id, name: 'Plane', heightMm: 3048 } as never
    const saved = render(<MountingPlaneProperties plane={plane} levelName="Level 1" partsOnIt={1} canEdit onSave={onSave} onDelete={() => {}} />)
    for (const blank of ['', '  ']) {
      fireEvent.change(screen.getByLabelText('Height above Level 1 (ft)'), { target: { value: blank } })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      expect(screen.getByRole('alert')).toHaveTextContent('Height is a number of feet.')
    }
    expect(onSave).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Height above Level 1 (ft)'), { target: { value: '0' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(onSave).toHaveBeenCalledWith({ heightMm: 0 })
    saved.unmount()

    const onAdd = jest.fn(() => null)
    const corner = { x: 0, y: 0 }
    render(<MountingPlaneDialog levels={[{ id: 'l1', name: 'Level 1' }]} initialLevelId="l1" rectFor={() => ({ corner1: corner, corner2: { x: 3048, y: 3048 } })} onCancel={() => {}} onAdd={onAdd} />)
    for (const field of ['mounting-plane-height', 'bm-plane-x1']) {
      const input = field === 'bm-plane-x1' ? screen.getByLabelText('West x') : screen.getByTestId(field)
      fireEvent.change(input, { target: { value: '' } })
      fireEvent.click(screen.getByTestId('mounting-plane-add'))
      expect(screen.getByRole('alert')).toHaveTextContent('Height and corners are numbers of feet.')
      expect(onAdd).not.toHaveBeenCalled()
      fireEvent.change(input, { target: { value: '0' } })
    }
    fireEvent.click(screen.getByTestId('mounting-plane-add'))
    expect(onAdd).toHaveBeenCalledWith('l1', expect.any(String), 0, corner, { x: 3048, y: 3048 })
  })
  it('group properties length and move fields', () => {
    const totals = { summary: { segments: 2, fittings: 1, parts: 0, lengthMm: 1829, flowEntering: null, domain: 'duct' }, pressure: [] } as never
    const props = { scope: 'run', count: 3, totals, canEdit: true, onMove: noop, onResize: noop, onDelete: () => {} }
    const metric = render(<GroupProperties {...props} units="metric" />)
    expectMetric(screen.getByText('Length').nextElementSibling?.textContent ?? '')
    expect(screen.getByLabelText('East (mm)')).toBeInTheDocument()
    metric.unmount()
    render(<GroupProperties {...props} />)
    expect(screen.getByText('Length').nextElementSibling?.textContent).toBe('6.0 ft')
    expect(screen.getByLabelText('East (ft)')).toBeInTheDocument()
  })
  it('wall height entry', () => {
    const metric = render(<WallHeightEntry currentMm={2743} units="metric" onSet={() => {}} onClose={() => {}} />)
    expectMetric((screen.getByTestId('architecture-wall-height-entry-input') as HTMLInputElement).value)
    metric.unmount()
    render(<WallHeightEntry currentMm={3048} onSet={() => {}} onClose={() => {}} />)
    expect(screen.getByTestId('architecture-wall-height-entry-input')).toHaveValue(`10'-0"`)
  })
  it('wall top field', () => {
    const props = { el: wall, submit: noop, editBlocked: null, notify: () => {} }
    const metric = render(<WallTopField {...props} model={withWall('metric')} />)
    expectMetric(screen.getByTestId('architecture-wall-top-words').textContent ?? '')
    expectMetric((screen.getByTestId('architecture-wall-height') as HTMLInputElement).value)
    metric.unmount()
    render(<WallTopField {...props} model={withWall('imperial')} />)
    expect(screen.getByTestId('architecture-wall-height')).toHaveValue(`9'-0"`)
  })
  it('opening sill field', () => {
    const props = { el: window, submit: noop, editBlocked: null, notify: () => {} }
    const metric = render(<OpeningSillField {...props} model={withWall('metric')} />)
    expectMetric(screen.getByTestId('architecture-opening-sill-words').textContent ?? '')
    metric.unmount()
    render(<OpeningSillField {...props} model={withWall('imperial')} />)
    expect(screen.getByTestId('architecture-opening-sill-words').textContent).toMatch(/head is at \d+'-[\d.]+"\./)
  })
  it('reinitializes numeric drafts when switching display units in place', () => {
    const part = { ...meta, id: id('p1'), kind: 'part', typeId: id('pt'), levelId: level.id, mark: 'P-1', offsetMm: 3048, values: {}, position: { x: 0, y: 0 } } as never
    const saved: unknown[] = []
    const partProps = { part, type: null, typeId: 'pt', levelName: 'Level 1', canEdit: true, saving: 'saved' as const, saveMessage: null, formatValue: () => '', partsOfType: () => 1, onInstance: (patch: unknown) => { saved.push(patch); return null }, onType: noop, onRotate: noop, onDelete: () => {} }
    const partView = render(<TooltipProvider><PartInspector {...partProps} /></TooltipProvider>)
    expect(screen.getByLabelText('Height above level (ft)')).toHaveValue('10')
    partView.rerender(<TooltipProvider><PartInspector {...partProps} profile={displayProfileOf(units)} /></TooltipProvider>)
    expect(screen.getByLabelText('Height above level (mm)')).toHaveValue('3048')
    expect(saved).toEqual([])
    partView.unmount()

    const wallEntry = render(<WallHeightEntry currentMm={3048} units="imperial" onSet={() => {}} onClose={() => {}} />)
    expect(screen.getByRole('textbox')).toHaveValue(`10'-0"`)
    wallEntry.rerender(<WallHeightEntry currentMm={3048} units="metric" onSet={() => {}} onClose={() => {}} />)
    expect(screen.getByRole('textbox')).toHaveValue('3 048 mm')
    wallEntry.unmount()

    const totals = { summary: { segments: 2, fittings: 1, parts: 0, lengthMm: 1829, flowEntering: null, domain: 'duct' }, pressure: [] } as never
    const groupProps = { scope: 'run', count: 3, totals, canEdit: true, onMove: noop, onResize: noop, onDelete: () => {} }
    const groupView = render(<GroupProperties {...groupProps} units="imperial" />)
    fireEvent.change(screen.getByLabelText('East (ft)'), { target: { value: '10' } })
    expect(screen.getByLabelText('East (ft)')).toHaveValue('10')
    groupView.rerender(<GroupProperties {...groupProps} units="metric" />)
    expect(screen.getByLabelText('East (mm)')).toHaveValue('0')
  })
})

describe('sheet, tag and schedule text that follows the model', () => {
  const imperialModel: ModelState = { ...model, settings: { ...DEFAULT_SETTINGS, unitSystem: 'imperial' } }
  // Sheet dimensions: a dimension style that names no units follows the model; units it names from the other system read as their pair.
  it('sheet dimension text', () => {
    expectMetric(formatLength(1829, styleOf(undefined, units)))
    expect(formatLength(1829, styleOf(undefined))).toBe(`6'-0"`)
    expectMetric(formatLength(1829, styleOf({ style: { units: 'ft_in' } }, units)))
    expect(formatLength(1829, styleOf({ style: { units: 'ft_in' } }))).toBe(`6'-0"`)
  })
  // Tags: a duct tag's length field, when its style names no units.
  it('tag length field', () => {
    expectMetric(tagFieldValue(model, duct, 'length'))
    expect(tagFieldValue(imperialModel, duct, 'length')).toBe(`6'-0"`)
    expectMetric(tagFieldValue(model, duct, 'length', { units: 'ft_in' }))
    expect(tagFieldValue(imperialModel, duct, 'length', { units: 'ft_in' })).toBe(`6'-0"`)
  })
  // Room tags: area, when the style names no units.
  it('tag area', () => {
    expectMetric(tagAreaText(9.29, undefined, units))
    expect(tagAreaText(9.29)).toBe('100 SF')
    expectMetric(tagAreaText(9.29, 'ft_in', units))
    expect(tagAreaText(9.29, 'ft_in')).toBe('100 SF')
  })
  // Duct schedule LENGTH column (records.ts), handed the model.
  it('duct schedule length column', () => {
    const table = evaluateSchedule(model, { category: 'duct', columns: [{ field: 'length' }] })
    expectMetric(table.rows[0]?.[0] ?? '')
    expect(evaluateSchedule(imperialModel, { category: 'duct', columns: [{ field: 'length' }] }).rows[0]?.[0]).toBe(`6'-0"`)
  })
})

/**
 * Still leaking (later PRs): wall end drag hint and draft label, session hints
 * (model-session), placement where-text, route elevation and slope, run move and
 * run properties (#666: `feetInches(mm, unitSystemOf(model))`), ceiling tool,
 * calibrate underlay, dedicated space form, part clearance editor and curb,
 * group and selection duct-size inputs' fittings, code zones, linked envelope,
 * proposed rooms and fire areas reviews, crop box, print dialog and title
 * blocks, run pressure, 3D level labels.
 */
describe('surfaces that hardcode imperial today', () => {
  // Wall end drag hint (WallEndGrips).
  it.failing('wall end drag hint', () => expectMetric(withUnits(endDragHint)(model.elements, 'w1', 'end', null, 1829, false, units)))
})
