/**
 * @jest-environment node
 *
 * The schedule grid on a metric model shows a field stored in feet or cfm in
 * the model's units, as the sheet prints it (#659 review). The engine puts a
 * field's own unit on its column (`ft` on a gas pipe length, `in` on a pipe
 * size, `cfm` on a nameplate airflow); the grid used to treat that as the
 * column's display unit, so a 3.81 m gas pipe showed "13" under "ft". A unit
 * the schedule gives a column reads in the model's system, as the sheet prints
 * it (`ft` is metres here), and an imperial model's grid shows what it showed
 * before. The columns come from a real schedule session, so
 * they carry the metadata the grid gets from the model server.
 */
import { openModelSchedule } from '@permitzip/bim-sync'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { fieldProviderRegistry, formatSchedulePaperCell, type ScheduleDefinitionV2 } from '@permitzip/bim-kernel'
import { openSchedule, scheduleProfile, type RowSet } from '@permitzip/bim-kernel/schedules'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { columnDisplayOf, createScheduleUnits, rowSetToCsv, type ScheduleUnits } from '@permitzip/bim-schedules-ui'
import { scheduleGridUnits } from '../src/editor/schedules/schedule-planner'

const base = { filters: [], sort: [], groups: [], grandTotals: false, itemize: true, presentation: { kind: 'list' as const }, display: { textSizeMm: 2.5, emptyText: 'NONE' } }

const GAS: ScheduleDefinitionV2 = {
  ...base,
  name: 'Gas pipes',
  source: { kind: 'classes', classes: ['mep.pipe'], includeSubclasses: true },
  columns: [
    { id: 'gas.length', kind: 'field', path: 'gas.length' },
    { id: 'pipe.size', kind: 'field', path: 'pipe.size' },
    { id: 'length_ft', kind: 'field', path: 'gas.length', heading: 'LENGTH IN FEET', unit: 'ft' },
  ],
}

const AIRFLOW: ScheduleDefinitionV2 = {
  ...base,
  name: 'Equipment airflow',
  source: { kind: 'classes', classes: ['mep.equipment'], includeSubclasses: true },
  columns: [{ id: 'own.cfm', kind: 'field', path: 'own.cfm' }],
}

/** 12'-6" of pipe, a 2" size and 100 L/s, in SI. */
const VALUES: Record<string, number> = { 'gas.length': 3.81, 'pipe.size': 0.0508, length_ft: 3.81, 'own.cfm': 0.1 }

/** The definition's columns as the engine builds them, holding one row of `VALUES`. */
function rowSet(def: ScheduleDefinitionV2): RowSet {
  const rows = openSchedule({ elements: {}, connections: {} } as never, def, { viewId: 'v', revision: 1, registry: fieldProviderRegistry() }).rows() as unknown as RowSet
  const values = new Map(rows.columns.map((c) => [c.id, { type: 'quantity' as const, kind: c.quantityKind!, values: new Float64Array([VALUES[c.id] ?? NaN]) }]))
  return { ...rows, rowCount: 1, rowKeys: ['r1'], elementIds: ['e1'], values } as RowSet
}

const csv = (def: ScheduleDefinitionV2, units: ScheduleUnits) => rowSetToCsv(rowSet(def), units).split('\n')

describe('schedule grid: a field stored in US units on a metric model', () => {
  beforeAll(() => installFirstPartyAddOns())

  it('S-301 distinguishes widths in the US grid even when both print as eight inches', () => {
    const model = twoLevels('column-pieces')
    for (const [i, widthMm] of [203, 203.2].entries()) {
      model.ok({ type: 'create_element', elementId: 'c' + i, levelId: 'L1', kind: 'column', classId: 'struct.column_steel', placement: { kind: 'point', position: { x: i * 4000, y: 0 } }, size: { widthMm, depthMm: 203 }, values: { mark: 'C' + i } })
    }
    const pieces: ScheduleDefinitionV2 = {
      ...base, name: 'Column pieces', source: { kind: 'classes', classes: ['struct.column_steel'], includeSubclasses: true },
      columns: [{ id: 'width', kind: 'field', path: 'width' }],
      groups: [{ path: 'section', header: false, footer: false, totals: false }], itemize: false,
    }
    const context = { viewId: 'pieces', revision: model.head.revision }
    const grid = (itemize: boolean) => rowSetToCsv(openModelSchedule(model.head, { ...pieces, itemize }, context).rows(), scheduleGridUnits(pieces, 'imperial'))
    expect(grid(true)).toContain('203.2')
    expect(grid(false)).toContain('<varies>')
    expect(openSchedule(model.head, pieces, { ...context, registry: fieldProviderRegistry() }).rows().varying).toBeUndefined()
  })

  it('the engine puts the field own unit on the column (what the grid used to take as its display unit)', () => {
    const units = Object.fromEntries(rowSet(GAS).columns.map((c) => [c.id, c.unit]))
    expect(units).toEqual({ 'gas.length': 'ft', 'pipe.size': 'in', length_ft: 'ft' })
    expect(rowSet(AIRFLOW).columns[0]?.unit).toBe('cfm')
  })

  it('shows lengths in millimetres and airflow in L/s, as the sheet prints them', () => {
    const [head, row] = csv(GAS, scheduleGridUnits(GAS, 'metric'))
    expect(head).toBe('Gas pipe developed length (mm),Pipe nominal size (mm),LENGTH IN FEET (m)')
    expect(row?.split(',').slice(0, 2)).toEqual(['3 810', '51'])
    const [airHead, airRow] = csv(AIRFLOW, scheduleGridUnits(AIRFLOW, 'metric'))
    expect(airHead).toBe('Supply airflow (L/s)')
    expect(airRow).toBe('100')
  })

  it('reads a bare typed number in the unit the column shows', () => {
    const units = scheduleGridUnits(GAS, 'metric')
    const [length, , inFeet] = rowSet(GAS).columns
    expect(units.parse('3810', 'length', columnDisplayOf(units, length!))).toEqual({ ok: true, si: expect.closeTo(3.81, 9) })
    expect(units.parse('10', 'length', columnDisplayOf(units, inFeet!))).toEqual({ ok: true, si: expect.closeTo(10, 9) })
    const air = scheduleGridUnits(AIRFLOW, 'metric')
    expect(air.parse('100', 'flow_air', columnDisplayOf(air, rowSet(AIRFLOW).columns[0]!))).toEqual({ ok: true, si: expect.closeTo(0.1, 9) })
  })

  it('reads a unit the schedule pins from the other system as its pair, at the precision the sheet prints it with', () => {
    // A template written in feet: the grid and the sheet both show metres on a metric model, never feet.
    const [, row] = csv(GAS, scheduleGridUnits(GAS, 'metric'))
    expect(row?.split(',')[2]).toBe('3.810')
    const inFeet = rowSet(GAS).columns[2]!
    expect(formatSchedulePaperCell(inFeet, GAS.columns[2], scheduleProfile(GAS, 'metric'), 3.81)).toBe('3.810 m')
    expect(formatSchedulePaperCell(inFeet, GAS.columns[2], scheduleProfile(GAS, 'imperial'), 3.81)).toBe('12.50 ft')
  })

  it('shows an imperial model exactly as before', () => {
    expect(csv(GAS, scheduleGridUnits(GAS, 'imperial'))).toEqual(csv(GAS, createScheduleUnits()))
    expect(csv(AIRFLOW, scheduleGridUnits(AIRFLOW, 'imperial'))).toEqual(csv(AIRFLOW, createScheduleUnits()))
  })
})

describe('unit markers on schedules saved before {unit}', () => {
  beforeAll(() => installFirstPartyAddOns())

  function columns(def: ScheduleDefinitionV2, unitSystem: 'metric' | 'imperial') {
    return openSchedule(
      { elements: {}, connections: [], settings: { unitSystem } } as never,
      def, { viewId: 'v', revision: 1, registry: fieldProviderRegistry() },
    ).rows().columns
  }

  it('uses the final field-unit marker as a pin, including the precision, without changing the saved definition', () => {
    const def: ScheduleDefinitionV2 = {
      ...base, name: 'Easements', source: { kind: 'classes', classes: ['civil.easement'], includeSubclasses: true },
      columns: [{ id: 'width', kind: 'field', path: 'civil.easement_width_ft', heading: 'WIDTH (FT)', precision: { kind: 'decimals', digits: 1 } }],
    }
    const saved = JSON.stringify(def)
    const [width] = columns(def, 'metric')
    expect(width!.heading).toBe('WIDTH (M)')
    const units = scheduleGridUnits(def, 'metric')
    const display = columnDisplayOf(units, width!)
    expect(units.heading('length', display)).toBe('m')
    expect(units.format('length', 3.048, display)).toBe('3.05')
    expect(units.parse('3.05', 'length', display)).toEqual({ ok: true, si: 3.05 })
    expect(formatSchedulePaperCell(width!, def.columns[0], scheduleProfile(def, 'metric'), 3.048)).toBe('3.05 m')
    const [original] = columns(def, 'imperial')
    expect(original!.heading).toBe('WIDTH (FT)')
    expect(formatSchedulePaperCell(original!, def.columns[0], scheduleProfile(def, 'imperial'), 3.048)).toBe('10.0 ft')
    expect(JSON.stringify(def)).toBe(saved)
  })

  it('pairs terminal unit markers only, leaving custom words and embedded abbreviations alone', () => {
    const def: ScheduleDefinitionV2 = {
      ...base, name: 'Drainage', source: { kind: 'classes', classes: ['civil.storm_pipe'], includeSubclasses: true },
      columns: ['INC. AC', 'TOTAL AC', 'FROM (AC) DESIGN', 'LOAD HVAC', 'TOTAL AC DESIGN'].map((heading, i) => ({
        id: 'area-' + i, kind: 'field', path: 'civil.pipe_inc_acres', unit: 'acre', heading, precision: { kind: 'decimals', digits: 3 },
      })),
    }
    const metric = columns(def, 'metric')
    expect(metric.map(c => c.heading)).toEqual(['INC. HA', 'TOTAL HA', 'FROM (AC) DESIGN', 'LOAD HVAC', 'TOTAL AC DESIGN'])
    expect(formatSchedulePaperCell(metric[0]!, def.columns[0], scheduleProfile(def, 'metric'), 4046.8564224)).toBe('0.405 ha')
    expect(columns(def, 'imperial').map(c => c.heading)).toEqual(def.columns.map(c => c.heading))
  })
})
