/**
 * @jest-environment node
 *
 * The schedule grid shows a metric model's schedule in metric (survey gap 7,
 * #659): a schedule that names no display profile takes the model's units, a
 * profile it names wins, and a v1 schedule keeps the feet and inches the grid
 * always showed it in. Without this the grid fell back to US feet-inches.
 */
import { PROFILE_METRIC_MM, PROFILE_US_FEET_INCHES } from '@permitzip/bim-units'
import { createScheduleUnits } from '@permitzip/bim-schedules-ui'
import { scheduleV1ToV2 } from '@permitzip/bim-kernel/schedules'
import type { ScheduleDefinitionV2 } from '@permitzip/bim-kernel'
import { scheduleGridProfile } from '../src/editor/schedules/schedule-planner'

const DUCTS: ScheduleDefinitionV2 = {
  name: 'Duct lengths',
  source: { kind: 'classes', classes: ['mep.duct'], includeSubclasses: true },
  columns: [{ id: 'length', kind: 'field', path: 'length' }],
  filters: [],
  sort: [],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: 'list' },
  display: { textSizeMm: 2.5, emptyText: 'NONE' },
}

/** 12'-6", in metres, as the grid's cells hold it. */
const LENGTH_SI = 3.81

const cell = (definition: ScheduleDefinitionV2 | null, units: 'imperial' | 'metric') => createScheduleUnits(scheduleGridProfile(definition, units)).format('length', LENGTH_SI)

describe('schedule grid units', () => {
  it('shows a metric model in millimetres, also before the schedule definition has loaded', () => {
    expect(scheduleGridProfile(DUCTS, 'metric')).toBe(PROFILE_METRIC_MM)
    expect(cell(DUCTS, 'metric')).toBe('3 810')
    expect(cell(null, 'metric')).toBe('3 810')
  })

  it('shows an imperial model in feet and inches, as before', () => {
    expect(scheduleGridProfile(DUCTS, 'imperial')).toBe(PROFILE_US_FEET_INCHES)
    expect(cell(DUCTS, 'imperial')).toBe(createScheduleUnits().format('length', LENGTH_SI))
    expect(cell(null, 'imperial')).toBe(createScheduleUnits().format('length', LENGTH_SI))
  })

  it('lets a profile the schedule names win, and keeps a v1 schedule in feet and inches', () => {
    const named = { ...DUCTS, display: { ...DUCTS.display, profile: PROFILE_US_FEET_INCHES.id } }
    expect(scheduleGridProfile(named, 'metric')).toBe(PROFILE_US_FEET_INCHES)
    const v1 = scheduleV1ToV2({ category: 'duct', columns: [{ field: 'length' }] })
    expect(scheduleGridProfile(v1, 'metric')).toBe(PROFILE_US_FEET_INCHES)
  })
})
