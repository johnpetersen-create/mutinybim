import { DEFAULT_SETTINGS, displayProfileOf, quantityText } from '@permitzip/bim-kernel'
import { PROFILE_METRIC_MM, PROFILE_US_FEET_INCHES } from '@permitzip/bim-units'

const imperial = { settings: { ...DEFAULT_SETTINGS, unitSystem: 'imperial' as const } }
const metric = { settings: { ...DEFAULT_SETTINGS, unitSystem: 'metric' as const } }

describe('Computed quantity display follows the model unit system', () => {
  it('resolves the kernel display profile from model settings', () => {
    expect(displayProfileOf(imperial)).toBe(PROFILE_US_FEET_INCHES)
    expect(displayProfileOf(metric)).toBe(PROFILE_METRIC_MM)
  })

  it('formats lengths in feet-and-inches or mm from the same SI value', () => {
    const lengthSi = 3.048
    expect(quantityText(imperial, 'length', lengthSi)).toBe(`10'-0"`)
    expect(quantityText(metric, 'length', lengthSi)).toBe('3 048 mm')
    expect(quantityText(imperial, 'length', lengthSi)).toBe(`10'-0"`)
  })

  it('formats inch-native fields in decimal inches on imperial models and mm on metric models', () => {
    expect(quantityText(imperial, 'length', 6, 'in')).toBe('6.00 in')
    expect(quantityText(metric, 'length', 6, 'in')).toBe('152 mm')
  })

  it('formats other physical quantities (area, force, airflow) in the active unit system', () => {
    // 10 m² -> ft² in imperial, m² in metric
    expect(quantityText(imperial, 'area', 10)).toContain('ft²')
    expect(quantityText(metric, 'area', 10)).toContain('m²')
    // 4448.2216 N (1 kip) -> kips in imperial, kN in metric
    const forceSi = 4448.2216
    expect(quantityText(imperial, 'force', forceSi)).not.toBe(quantityText(metric, 'force', forceSi))
    expect(quantityText(metric, 'force', forceSi)).toContain('kN')
  })
})
