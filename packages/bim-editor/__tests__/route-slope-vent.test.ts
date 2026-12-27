import { routeSlope } from '../src/editor/route-slope'
import type { RouteChoices } from '../src/editor/RoutePanel'

/**
 * The Route tool sends a slope on a vent as on a drain: a vent has to drain
 * back to the drainage pipe by gravity (IPC 905.2). With no slope chosen a
 * vent stays level, so it sends no fall direction alone (the kernel refuses
 * flow without slope on a vent). Water never sends one.
 */
const choices = (over: Partial<RouteChoices>): RouteChoices => ({ kind: 'pipe', slopeInPerFt: '', slopeDirection: 'auto', ...over }) as unknown as RouteChoices

describe('routeSlope', () => {
  it('a vent with a slope sends it and its fall direction', () => {
    expect(routeSlope(choices({ slopeInPerFt: '0.125', slopeDirection: 'down' }), 'vent')).toEqual({ slopeInPerFt: 0.125, flow: 'with_points' })
  })
  it('a vent with no slope sends nothing: it stays level', () => {
    expect(routeSlope(choices({ slopeDirection: 'down' }), 'vent')).toEqual({})
  })
  it('a site storm or sewer pipe sends its slope as a vent does', () => {
    for (const kind of ['civil.storm', 'civil.sanitary'] as const) {
      expect(routeSlope(choices({ slopeInPerFt: '0.06', slopeDirection: 'down' }), kind)).toEqual({ slopeInPerFt: 0.06, flow: 'with_points' })
      expect(routeSlope(choices({ slopeDirection: 'down' }), kind)).toEqual({})
    }
    expect(routeSlope(choices({ slopeInPerFt: '0.06' }), 'civil.water')).toEqual({})
  })
  it('a drain with no slope still sends its fall direction (control)', () => {
    expect(routeSlope(choices({ slopeDirection: 'up' }), 'sanitary')).toEqual({ flow: 'against_points' })
  })
  it('domestic water never sends a slope', () => {
    expect(routeSlope(choices({ slopeInPerFt: '0.125' }), 'domestic_cold_water')).toEqual({})
  })
})
