/** The Ventilation panel's unit line: the outdoor air a unit states for heating prints beside its other one, a stated 0 included. */
import { asElementId, type ZoneServingUnit, type ZoneVentilation } from '@permitzip/bim-kernel'
import { qty } from '@permitzip/bim-units'
import { ventilationZoneRow } from '../src/editor/ventilation/ventilation-rows'

const air = (cfm: number) => qty('flow_air', cfm, 'cfm')
const row = (unit: Partial<ZoneServingUnit>) => {
  const standard = { standard: 'imc' as const, label: 'IMC 2021', voz: air(660), exhaust: null, missing: [] }
  const zone: ZoneVentilation = {
    zoneId: asElementId('z'), name: 'East', spaceIds: [asElementId('a')], systemNote: '',
    standards: { imc: standard, ashrae_62_1: { ...standard, standard: 'ashrae_62_1' } },
    governing: { standard: 'imc', from: 'default', text: 'IMC 2021 governs' },
    servedBy: { id: asElementId('u'), mark: 'RTU-1', outdoorAir: air(750), zoneCount: 1, comparison: 'meets', required: air(717), requiredWarm: air(776), ...unit },
  }
  return ventilationZoneRow(zone)
}

it('prints the heating outdoor air only when the unit states one', () => {
  expect(row({}).unitOa).toBe('750 cfm')
  expect(row({ outdoorAirWarm: air(780) }).unitOa).toBe('750 cfm (780 cfm with warm supply air)')
  expect(row({ outdoorAirWarm: air(0) }).unitOa).toBe('750 cfm (0 cfm with warm supply air)')
  expect(row({ outdoorAirWarm: air(780) }).unitNeeds).toBe('717 cfm (776 cfm with warm supply air)')
})
